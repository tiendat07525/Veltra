import { Test, TestingModule } from '@nestjs/testing';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import { FriendGraphService } from '../src/friend/friend-graph.service';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../src/auth/authenticated-request';

// Controllers only read req.user; the rest of the Express request is irrelevant here
const asReq = (user: Partial<AuthenticatedUser>) =>
  ({ user }) as unknown as AuthenticatedRequest;

describe('UsersController (Security & Functionality)', () => {
  let controller: UsersController;

  const mockUsersService = {
    findOne: jest.fn(),
    findOwnProfile: jest.fn(),
    findAll: jest.fn(),
    findPublicProfile: jest.fn(),
    create: jest.fn(),
  };

  const mockFriendGraph = {
    mutualCounts: jest.fn(),
    profileCard: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        {
          provide: UsersService,
          useValue: mockUsersService,
        },
        { provide: FriendGraphService, useValue: mockFriendGraph },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<UsersController>(UsersController);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('FULLAUDIT-001 Remediation: Removal of POST /users', () => {
    it('should NOT define a create method or POST route for unauthenticated account creation', () => {
      const controllerRecord = controller as unknown as Record<string, unknown>;
      const prototypeRecord = UsersController.prototype as unknown as Record<
        string,
        unknown
      >;
      expect(controllerRecord.create).toBeUndefined();
      expect(prototypeRecord.create).toBeUndefined();
    });
  });

  describe('Legitimate User Functionality', () => {
    it('should get own profile via getProfile', async () => {
      const mockUser = {
        _id: 'user1',
        username: 'testuser',
        email: 'test@example.com',
      };
      mockUsersService.findOwnProfile.mockResolvedValue(mockUser);

      const result = await controller.getProfile(asReq({ id: 'user1' }));
      expect(result).toEqual(mockUser);
      expect(mockUsersService.findOwnProfile).toHaveBeenCalledWith('user1');
    });

    it('should find users via findAll with bounded pagination query and mutual friend counts', async () => {
      const paginatedResult = {
        data: [
          { _id: 'user1', username: 'user1' },
          { _id: 'user3', username: 'user3' },
        ],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      };
      mockUsersService.findAll.mockResolvedValue(paginatedResult);
      mockFriendGraph.mutualCounts.mockResolvedValue(new Map([['user1', 4]]));

      const queryDto = { page: 1, limit: 20, search: 'test' };
      const result = await controller.findAll(asReq({ id: 'me' }), queryDto);
      expect(result).toEqual({
        ...paginatedResult,
        data: [
          { _id: 'user1', username: 'user1', mutualFriendCount: 4 },
          { _id: 'user3', username: 'user3', mutualFriendCount: 0 },
        ],
      });
      expect(mockUsersService.findAll).toHaveBeenCalledWith(queryDto);
      // The viewer comes from the session, never from the query
      expect(mockFriendGraph.mutualCounts).toHaveBeenCalledWith('me', [
        'user1',
        'user3',
      ]);
    });

    it('should answer findOne with the profile card as the caller sees it', async () => {
      const card = { _id: 'user2', username: 'user2', relation: 'none' };
      mockFriendGraph.profileCard.mockResolvedValue(card);

      const result = await controller.findOne('user2', asReq({ id: 'me' }));
      expect(result).toEqual(card);
      expect(mockFriendGraph.profileCard).toHaveBeenCalledWith('me', 'user2');
    });
  });
});
